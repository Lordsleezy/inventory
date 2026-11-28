/**
 * eBay Post-Order returns for the selling account.
 * Not-as-described refunds include the original shipping and the seller pays
 * the return label. Change-of-mind refunds are the item price only, and a
 * used or damaged remorse return can deduct up to 50% after a note and photo.
 * https://developer.ebay.com/api-docs/user-guides/static/post-order-user-guide/post-order-returns.html
 * https://developer.ebay.com/devzone/post-order/types/RefundFeeTypeEnum.html
 * https://www.ebay.com/help/policies/return-policy/return-policy?id=4210
 */
import { userTokenForAccount } from "./ebay-accounts.mjs";
import { assertEbaySellerWrite } from "./ebay-write-guard.mjs";
import { ebayHosts } from "./ebay-env.mjs";
import { ingestReturnRow } from "./returns.mjs";
import { serviceClient } from "./server.mjs";

const REMORSE = /remorse|ordered_wrong|ordered_accident|found_better|changed_mind|no_longer_need|just_didn/i;
const SNAD = /not_as_described|snad|defective|damaged|wrong_item|missing|fake|counterfeit|doesn.?t_match/i;

export function deductionRefundCents(itemCents, percent) {
  const item = Math.max(0, Math.round(Number(itemCents) || 0));
  const pct = Math.min(50, Math.max(0, Math.round(Number(percent) || 0)));
  const deducted = Math.min(item, Math.round((item * pct) / 100));
  return { refundCents: item - deducted, deductedCents: deducted, percent: pct };
}

function moneyValue(node) {
  const raw = node?.value ?? node?.amount ?? node;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function firstMoney(row, keys) {
  for (const key of keys) {
    const cents = moneyValue(row?.[key]);
    if (cents > 0) return cents;
  }
  return 0;
}

export function ebayRefundPlan({ reason, fault, itemCents, shippingCents }) {
  const blob = `${reason || ""} ${fault || ""}`;
  const snad = SNAD.test(blob) || fault === "seller";
  const remorse = !snad && (REMORSE.test(blob) || reason === "buyer_remorse" || fault === "buyer");
  const item = Math.max(0, Math.round(Number(itemCents) || 0));
  const shipping = Math.max(0, Math.round(Number(shippingCents) || 0));
  if (remorse) {
    return {
      kind: "remorse",
      reasonLabel: "Change of mind",
      refundCents: item,
      itemCents: item,
      originalShippingCents: shipping,
      includeOriginalShipping: false,
      labelPaidBy: "buyer",
      deductionAllowed: true,
    };
  }
  return {
    kind: "snad",
    reasonLabel: "Not as described",
    refundCents: item + shipping,
    itemCents: item,
    originalShippingCents: shipping,
    includeOriginalShipping: shipping > 0,
    labelPaidBy: "seller",
    deductionAllowed: false,
  };
}

export function mapEbayReturn(row) {
  const reason = String(row?.creationInfo?.reason || row?.reason || "");
  const reasonType = String(row?.creationInfo?.reasonType || row?.reasonType || "");
  const blob = `${reason} ${reasonType}`;
  const remorse = REMORSE.test(blob) && !SNAD.test(blob);
  const itemCents = firstMoney(row, ["itemPrice", "purchasePrice"]) ||
    moneyValue(row?.sellerTotalRefund?.estimatedRefundAmount) ||
    moneyValue(row?.buyerTotalRefund?.estimatedRefundAmount);
  const shippingCents = firstMoney(row, ["shippingPrice", "originalShipping"]);
  const plan = ebayRefundPlan({
    reason: remorse ? "buyer_remorse" : SNAD.test(blob) ? "not_as_described" : reason,
    fault: remorse ? "buyer" : SNAD.test(blob) ? "seller" : "unknown",
    itemCents,
    shippingCents,
  });
  const state = String(row?.state || row?.status || "RETURN_REQUESTED").toLowerCase();
  // Refunded/closed money on eBay still leaves the garage Open for Mark received.
  let status = "requested";
  if (/rejected|declined/.test(state)) status = "denied";
  else if (/delivered|received/.test(state)) status = "received";
  else if (/in_transit|shipped/.test(state) && !/ready_to_ship|ready_for_shipping/.test(state)) status = "in_transit";
  const alreadyRefunded = /refunded|closed/.test(state) && !/rejected|declined/.test(state);
  const item = row?.creationInfo?.item || row?.item || {};
  return {
    channel: "ebay",
    external_return_id: String(row?.returnId || ""),
    external_order_id: String(row?.orderId || ""),
    sku: String(item.sku || row?.sellerItemId || row?.sku || ""),
    reason: remorse ? "buyer_remorse" : SNAD.test(blob) ? "not_as_described" : reason || "other",
    fault: remorse ? "buyer" : SNAD.test(blob) ? "seller" : "unknown",
    status,
    needs_decision: !alreadyRefunded && !/rejected|declined/.test(state),
    refund_cents: plan.refundCents,
    item_cents: itemCents,
    shipping_cents: shippingCents,
    label_paid_by: plan.labelPaidBy,
    return_label_cents: 0,
    buyer_name: row?.buyerLoginName || null,
    tracking_number: row?.returnShipmentInfo?.shipmentTracking?.trackingNumber || null,
    carrier: row?.returnShipmentInfo?.shipmentTracking?.carrierEnum || null,
    ebay_item_id: String(row?.creationInfo?.item?.itemId || row?.itemId || ""),
    raw_state: state,
    already_refunded: alreadyRefunded,
  };
}

function refundLineCents(detail, feeType) {
  const lines = detail?.detail?.refundInfo?.estimatedRefundDetail?.itemizedRefundDetails
    || detail?.refundInfo?.estimatedRefundDetail?.itemizedRefundDetails
    || detail?.detail?.refundInfo?.actualRefundDetail?.itemizedRefundDetails
    || detail?.refundInfo?.actualRefundDetail?.itemizedRefundDetails
    || [];
  const hit = lines.find((line) => String(line?.refundFeeType || "").toUpperCase() === feeType);
  return moneyValue(hit?.estimatedAmount ?? hit?.actualAmount ?? hit?.refundAmount);
}

/** Seller-paid return / replacement label from Post-Order detail. */
export function ebayLabelCostCents(detail) {
  const shipment =
    detail?.detail?.returnShipmentInfo
    || detail?.returnShipmentInfo
    || detail?.detail?.replacementShipmentInfo
    || detail?.replacementShipmentInfo
    || {};
  const paidBy = String(
    shipment?.labelPaidBy
    || shipment?.shippingLabelCost?.labelPaidBy
    || detail?.detail?.sellerReturnLabel?.labelPaidBy
    || "",
  ).toLowerCase();
  const cents =
    moneyValue(shipment?.shippingLabelCost?.totalAmount)
    || moneyValue(shipment?.shippingLabelCost)
    || moneyValue(detail?.detail?.sellerReturnLabel?.labelCost)
    || moneyValue(detail?.detail?.sellerReturnLabel?.totalAmount)
    || 0;
  return { cents, paidBy: paidBy || (cents > 0 ? "seller" : "") };
}

/** Prefer eBay's actual/estimated refund total when present. */
export function ebayActualRefundCents(detail, fallback = 0) {
  const actual =
    moneyValue(detail?.detail?.refundInfo?.actualRefundDetail?.totalAmount)
    || moneyValue(detail?.refundInfo?.actualRefundDetail?.totalAmount);
  if (actual > 0) return actual;
  const estimated =
    moneyValue(detail?.detail?.refundInfo?.estimatedRefundDetail?.estimatedAmount)
    || moneyValue(detail?.detail?.refundInfo?.estimatedRefundDetail?.totalAmount)
    || moneyValue(detail?.refundInfo?.estimatedRefundDetail?.estimatedAmount)
    || moneyValue(detail?.sellerTotalRefund?.actualRefundAmount)
    || moneyValue(detail?.sellerTotalRefund?.estimatedRefundAmount)
    || moneyValue(detail?.buyerTotalRefund?.actualRefundAmount)
    || moneyValue(detail?.buyerTotalRefund?.estimatedRefundAmount);
  if (estimated > 0) return estimated;
  const purchase = refundLineCents(detail, "PURCHASE_PRICE");
  const shipping = refundLineCents(detail, "ORIGINAL_SHIPPING");
  if (purchase + shipping > 0) return purchase + shipping;
  return Math.max(0, Math.round(Number(fallback) || 0));
}

export function ebayReturnKind(detail, summary = {}) {
  const blob = JSON.stringify({
    type: detail?.detail?.returnType || detail?.returnType || summary?.returnType || "",
    state: detail?.detail?.state || detail?.state || summary?.raw_state || "",
    outcome: detail?.detail?.outcome || detail?.outcome || "",
    decide: detail?.detail?.sellerResponseDue?.activityDue || "",
  }).toLowerCase();
  if (/replac/.test(blob)) return "replacement";
  return "return";
}

async function postOrder(account, method, path, body) {
  if (String(method || "GET").toUpperCase() !== "GET") assertEbaySellerWrite(account);
  const token = await userTokenForAccount(account);
  const { api } = ebayHosts(process.env.EBAY_ENV);
  const res = await fetch(`${api}${path}`, {
    method,
    headers: {
      Authorization: `TOKEN ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text.slice(0, 500) }; }
  if (!res.ok) {
    const message = json?.error?.[0]?.message || json?.errors?.[0]?.message || json?.message || text.slice(0, 300);
    const err = new Error(`eBay returns ${res.status}: ${message}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

export async function searchEbayReturns(account) {
  const json = await postOrder(account, "GET", "/post-order/v2/return/search?limit=200", null);
  const rows = json?.members || json?.returns || json?.returnSummaries || [];
  return rows.map(mapEbayReturn).filter((row) => row.external_return_id);
}

/**
 * eBay auto-approves many SNAD / in-policy returns (EBAY_RULE_AUTO_APPROVE) unless the
 * seller requires an RMA. Requiring RMA forces a manual seller response before the buyer
 * gets a return label. Advanced automation rules stay off — this only flips rmaRequired.
 * https://developer.ebay.com/devzone/post-order/post-order_v2_return_preference__post.html
 */
export async function getSellerReturnPreference(account) {
  return postOrder(account, "GET", "/post-order/v2/return/preference", null);
}

/** True when Floor must POST rmaRequired:true to stop EBAY_RULE_AUTO_APPROVE. */
export function rmaPreferenceNeedsUpdate(pref) {
  return !pref || pref.rmaRequired !== true;
}

export async function ensureNoAutoApproveReturns(account) {
  assertEbaySellerWrite(account);
  const current = await getSellerReturnPreference(account).catch(() => null);
  if (!rmaPreferenceNeedsUpdate(current)) {
    return { ok: true, rmaRequired: true, changed: false, advanceRulesEnabled: !!current.advanceRulesEnabled };
  }
  await postOrder(account, "POST", "/post-order/v2/return/preference", { rmaRequired: true });
  const after = await getSellerReturnPreference(account).catch(() => ({ rmaRequired: true }));
  return {
    ok: true,
    rmaRequired: after?.rmaRequired !== false,
    changed: true,
    advanceRulesEnabled: !!after?.advanceRulesEnabled,
  };
}

/** Approve a return that is waiting on the seller (RMA required). eBay then issues the label. */
export async function approveEbayReturn(account, returnId, { rmaNumber, note } = {}) {
  const rma = String(rmaNumber || "").trim() || `FLOOR-${String(returnId).slice(-8)}`;
  return postOrder(account, "POST", `/post-order/v2/return/${encodeURIComponent(returnId)}/decide`, {
    decision: "APPROVE",
    RMANumber: rma,
    comments: note ? { content: String(note).slice(0, 1000) } : undefined,
  });
}

async function skuForItem(storeId, itemId) {
  if (!itemId) return "";
  const sb = serviceClient();
  const { data } = await sb.from("listings").select("sku").eq("store_id", storeId).eq("channel", "ebay").eq("listing_id", itemId).limit(1).maybeSingle();
  return data?.sku || "";
}

export async function syncEbayReturns(storeId, account) {
  const preference = await ensureNoAutoApproveReturns(account).catch((err) => ({
    ok: false,
    error: String(err?.message || err).slice(0, 200),
  }));
  const rows = await searchEbayReturns(account);
  const saved = [];
  for (const row of rows) {
    const detail = await postOrder(account, "GET", `/post-order/v2/return/${encodeURIComponent(row.external_return_id)}`, null).catch(() => null);
    const itemCents = refundLineCents(detail, "PURCHASE_PRICE") || moneyValue(detail?.detail?.itemDetail?.itemPrice) || row.item_cents;
    const shippingCents = refundLineCents(detail, "ORIGINAL_SHIPPING") || row.shipping_cents;
    const plan = ebayRefundPlan({ reason: row.reason, fault: row.fault, itemCents, shippingCents });
    const label = ebayLabelCostCents(detail);
    const sellerPaidLabel = label.paidBy === "seller" || (!label.paidBy && plan.labelPaidBy === "seller");
    const labelCents = sellerPaidLabel ? label.cents : (label.paidBy === "seller" ? label.cents : 0);
    // Keep seller-paid label whenever eBay reports a cost (SNAD and replacements).
    const returnLabelCents = label.cents > 0 && (sellerPaidLabel || plan.labelPaidBy === "seller")
      ? label.cents
      : (plan.labelPaidBy === "seller" ? labelCents : 0);
    const kind = ebayReturnKind(detail, row);
    const refundCents = ebayActualRefundCents(detail, plan.refundCents);
    const title = String(detail?.detail?.itemDetail?.itemTitle || "");
    const titleSku = (title.match(/\bSKU\s+([A-Za-z0-9-]+)\b/) || [])[1] || "";
    const sku = row.sku || await skuForItem(storeId, row.ebay_item_id) || titleSku;
    const tracking =
      row.tracking_number
      || detail?.detail?.returnShipmentInfo?.shipmentTracking?.trackingNumber
      || detail?.detail?.replacementShipmentInfo?.shipmentTracking?.trackingNumber
      || null;
    const carrier =
      row.carrier
      || detail?.detail?.returnShipmentInfo?.shipmentTracking?.carrierEnum
      || detail?.detail?.replacementShipmentInfo?.shipmentTracking?.carrierEnum
      || null;
    const ingested = await ingestReturnRow(storeId, {
      ...row,
      sku,
      item_cents: itemCents,
      shipping_cents: shippingCents,
      refund_cents: refundCents,
      label_paid_by: returnLabelCents > 0 ? "seller" : plan.labelPaidBy,
      return_label_cents: returnLabelCents,
      tracking_number: tracking,
      carrier,
      return_kind: kind,
      force_physical_return: true,
    });
    // Seller already refunded on eBay: stamp refunded_at so Confirm refund hides,
    // but leave the row Open for Mark received / Back in stock.
    const actual =
      moneyValue(detail?.detail?.refundInfo?.actualRefundDetail?.totalAmount)
      || moneyValue(detail?.refundInfo?.actualRefundDetail?.totalAmount)
      || 0;
    if ((row.already_refunded || actual > 0) && ingested?.id && !ingested.refunded_at) {
      const sb = serviceClient();
      const now = new Date().toISOString();
      await sb.from("returns").update({
        refund_cents: Math.max(refundCents, actual, Number(ingested.refund_cents) || 0),
        refunded_at: now,
        closed_at: null,
        needs_decision: false,
        status: ["closed", "dispositioned", "refunded_no_return"].includes(String(ingested.status || ""))
          ? "requested"
          : ingested.status,
        updated_at: now,
      }).eq("id", ingested.id);
      await sb.rpc("return_apply_owner_profit_refund", { p_return_id: ingested.id }).catch(() => null);
      ingested.refunded_at = now;
    }
    saved.push(ingested);
  }
  return { ok: true, count: saved.length, username: account.username, preference };
}

function dollars(cents) {
  return (Math.max(0, Math.round(Number(cents) || 0)) / 100).toFixed(2);
}

export async function issueEbayReturnRefund(account, returnId, plan, note) {
  const lines = [
    { refundFeeType: "PURCHASE_PRICE", refundAmount: { value: dollars(plan.itemCents), currency: "USD" } },
  ];
  if (plan.includeOriginalShipping && plan.originalShippingCents > 0) {
    lines.push({
      refundFeeType: "ORIGINAL_SHIPPING",
      refundAmount: { value: dollars(plan.originalShippingCents), currency: "USD" },
    });
  }
  const total = lines.reduce((sum, line) => sum + Math.round(Number(line.refundAmount.value) * 100), 0);
  return postOrder(account, "POST", `/post-order/v2/return/${encodeURIComponent(returnId)}/issue_refund`, {
    comments: note ? { content: String(note).slice(0, 1000) } : undefined,
    refundDetail: {
      itemizedRefundDetail: lines,
      totalAmount: { value: dollars(total), currency: "USD" },
    },
  });
}

export async function issueEbayItemRefund(account, returnId, itemCents, note) {
  return issueEbayReturnRefund(account, returnId, ebayRefundPlan({
    reason: "buyer_remorse",
    fault: "buyer",
    itemCents,
    shippingCents: 0,
  }), note || "Refund of the item price. Original shipping is not refunded.");
}

export async function offerEbayPartialRefund(account, returnId, itemCents, percent, note) {
  const money = deductionRefundCents(itemCents, percent);
  if (!note || !String(note).trim()) throw new Error("A note about the condition is required before a deduction.");
  if (money.percent <= 0) throw new Error("Deduction percent must be greater than 0.");
  const value = (money.refundCents / 100).toFixed(2);
  await postOrder(account, "POST", `/post-order/v2/return/${encodeURIComponent(returnId)}/decide`, {
    decision: "OFFER_PARTIAL_REFUND",
    partialRefundAmount: { value, currency: "USD" },
    comments: { content: String(note).slice(0, 1000) },
  });
  return money;
}

export async function uploadEbayReturnFile(account, returnId, { filename, contentType, bytes }) {
  assertEbaySellerWrite(account);
  const token = await userTokenForAccount(account);
  const { api } = ebayHosts(process.env.EBAY_ENV);
  const form = new FormData();
  form.append("filePurpose", "ITEM_RELATED");
  form.append("file", new Blob([bytes], { type: contentType || "image/jpeg" }), filename || "condition.jpg");
  const res = await fetch(`${api}/post-order/v2/return/${encodeURIComponent(returnId)}/file/upload`, {
    method: "POST",
    headers: {
      Authorization: `TOKEN ${token}`,
      "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
    },
    body: form,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`eBay photo upload ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : { ok: true };
}
