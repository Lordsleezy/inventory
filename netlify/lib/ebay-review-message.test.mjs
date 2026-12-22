import assert from "node:assert/strict";
import test from "node:test";
import {
  REVIEW_MESSAGE_BODY,
  reviewMessageSkipReason,
  reviewMessageXml,
} from "./ebay-review-message.mjs";

const delivered = {
  channel: "ebay",
  status: "paid",
  delivered_at: "2026-12-21T20:00:00.000Z",
};

test("delivered eBay order can get one review message", () => {
  assert.equal(reviewMessageSkipReason(delivered, { now: Date.parse("2026-12-22T04:00:00.000Z") }), null);
});

test("skips orders that already got the message, or that have a problem", () => {
  const now = Date.parse("2026-12-22T04:00:00.000Z");
  assert.equal(reviewMessageSkipReason({ ...delivered, review_message_sent_at: delivered.delivered_at }, { now }), "already_sent");
  assert.equal(reviewMessageSkipReason({ ...delivered, refund_requested_at: delivered.delivered_at }, { now }), "refund");
  assert.equal(reviewMessageSkipReason({ ...delivered, tracking_exception: "RETURNED" }, { now }), "delivery_problem");
  assert.equal(reviewMessageSkipReason(delivered, { hasReturn: !!1, now }), "return");
  assert.equal(reviewMessageSkipReason({ ...delivered, delivered_at: "2026-12-01T00:00:00.000Z" }, { now }), "too_old");
  assert.equal(reviewMessageSkipReason({ ...delivered, channel: "depop" }, { now }), "not_ebay");
});

test("message asks for feedback/review and asks the buyer to reach out first", () => {
  assert.match(REVIEW_MESSAGE_BODY, /feedback\/review/);
  assert.match(REVIEW_MESSAGE_BODY, /reach out before leaving a negative review/);
  assert.match(REVIEW_MESSAGE_BODY, /Thanks for your purchase/);
  const xml = reviewMessageXml({ itemId: "123", buyerUsername: "buyer&one" });
  assert.match(xml, /<QuestionType>CustomizedSubject<\/QuestionType>/);
  assert.match(xml, /buyer&amp;one/);
  assert.match(xml, /feedback\/review/);
});
