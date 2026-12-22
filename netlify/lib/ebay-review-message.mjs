/**
 * After an eBay order is delivered, send one buyer message:
 * thank them, ask them to reach out if anything is wrong, and ask for feedback/review.
 * Ask once. Skip returns, refunds, cancellations, and delivery problems.
 */

export const REVIEW_MESSAGE_SUBJECT = "Thanks for your order";
export const REVIEW_MESSAGE_BODY =
  "Thanks for your purchase. Your order shows as delivered. If anything is wrong, please reach out before leaving a negative review. If everything looks good, we would appreciate your feedback/review.";

const LOOKBACK_MS = 2 * 24 * 60 * 60 * 1000;

export function reviewMessageSkipReason(order, { hasReturn = !!0, now = Date.now() } = {}) {
  if (!order || String(order.channel || "").toLowerCase() !== "ebay") return "not_ebay";
  if (order.review_message_sent_at) return "already_sent";
  if (!order.delivered_at) return "not_delivered";
  if (order.canceled_at || String(order.status || "") === "canceled") return "canceled";
  if (order.refund_requested_at || order.refund_id) return "refund";
  if (order.tracking_exception) return "delivery_problem";
  if (hasReturn) return "return";
  const delivered = Date.parse(order.delivered_at);
  if (!Number.isFinite(delivered) || now - delivered > LOOKBACK_MS) return "too_old";
  return null;
}

export function reviewMessageXml({ itemId, buyerUsername }) {
  const item = String(itemId || "").trim();
  const buyer = String(buyerUsername || "").trim();
  if (!item || !buyer) throw new Error("item_and_buyer_required");
  const esc = (value) => String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  return `<ItemID>${esc(item)}</ItemID>
<MemberMessage>
  <Subject>${esc(REVIEW_MESSAGE_SUBJECT)}</Subject>
  <Body>${esc(REVIEW_MESSAGE_BODY)}</Body>
  <QuestionType>CustomizedSubject</QuestionType>
  <RecipientID>${esc(buyer)}</RecipientID>
</MemberMessage>`;
}

async function listingIdForSku(sb, storeId, sku) {
  const { data, error } = await sb.from("listings")
    .select("listing_id")
    .eq("store_id", storeId)
    .eq("sku", sku)
    .eq("channel", "ebay")
    .not("listing_id", "is", null)
    .limit(1);
  if (error) throw new Error(error.message);
  return String(data?.[0]?.listing_id || "").trim();
}

async function buyerUsernameForOrder(sb, storeId, orderNo) {
  const { data, error } = await sb.from("channel_orders")
    .select("buyer_username")
    .eq("store_id", storeId)
    .eq("provider", "ebay")
    .eq("order_id", orderNo)
    .not("buyer_username", "is", null)
    .limit(1);
  if (error) throw new Error(error.message);
  return String(data?.[0]?.buyer_username || "").trim();
}

async function orderHasReturn(sb, orderId) {
  const { data, error } = await sb.from("returns")
    .select("id")
    .eq("web_order_id", orderId)
    .limit(1);
  if (error) throw new Error(error.message);
  return Boolean(data?.length);
}

export async function sendDeliveredReviewMessages(sb, { limit = 10, now = Date.now(), send } = {}) {
  const since = new Date(now - LOOKBACK_MS).toISOString();
  const { data: rows, error } = await sb.from("web_orders")
    .select("id,store_id,sku,channel,order_no,status,delivered_at,canceled_at,refund_requested_at,refund_id,tracking_exception,review_message_sent_at")
    .eq("channel", "ebay")
    .eq("status", "paid")
    .not("delivered_at", "is", null)
    .is("review_message_sent_at", null)
    .gte("delivered_at", since)
    .order("delivered_at", { ascending: !!1 })
    .limit(limit);
  if (error) throw new Error(error.message);

  const sendMessage = send || (async (payload) => {
    const { resolveEbayAccount, userToken } = await import("./ebay.mjs");
    const { sendBuyerOrderMessage } = await import("./ebay-trading.mjs");
    const account = await resolveEbayAccount(payload.storeId, { role: "selling" });
    const token = await userToken(payload.storeId, { _account: account, role: "selling" });
    return sendBuyerOrderMessage(token, payload, account);
  });

  const results = [];
  for (const order of rows || []) {
    const hasReturn = await orderHasReturn(sb, order.id);
    const skip = reviewMessageSkipReason(order, { hasReturn, now });
    if (skip) {
      results.push({ id: order.id, skipped: skip });
      continue;
    }
    try {
      const [itemId, buyerUsername] = await Promise.all([
        listingIdForSku(sb, order.store_id, order.sku),
        buyerUsernameForOrder(sb, order.store_id, order.order_no),
      ]);
      if (!itemId || !buyerUsername) throw new Error("missing_item_or_buyer");
      await sendMessage({ storeId: order.store_id, itemId, buyerUsername });
      const { error: saveError } = await sb.from("web_orders").update({
        review_message_sent_at: new Date(now).toISOString(),
        review_message_error: null,
      }).eq("id", order.id).is("review_message_sent_at", null);
      if (saveError) throw new Error(saveError.message);
      results.push({ id: order.id, sent: !!1 });
    } catch (err) {
      const message = String(err?.message || err).slice(0, 300);
      await sb.from("web_orders").update({ review_message_error: message }).eq("id", order.id);
      results.push({ id: order.id, error: message });
    }
  }
  return { considered: (rows || []).length, results };
}
