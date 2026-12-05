import assert from "node:assert/strict";
import test from "node:test";
import {
  BEST_OFFER_ENABLED,
  offerBodyWithBestOffer,
  withBestOfferEnabled,
} from "./ebay-best-offer.mjs";

test("withBestOfferEnabled forces Best Offer on under listingPolicies", () => {
  const policies = withBestOfferEnabled({
    fulfillmentPolicyId: "f1",
    bestOfferTerms: { bestOfferEnabled: (1 === 0) },
  });
  assert.equal(policies.fulfillmentPolicyId, "f1");
  assert.equal(policies.bestOfferTerms.bestOfferEnabled, BEST_OFFER_ENABLED);
});

test("offerBodyWithBestOffer strips top-level bestOfferTerms and enables under policies", () => {
  const body = offerBodyWithBestOffer({
    offerId: "o1",
    status: "PUBLISHED",
    listing: { listingId: "1" },
    warnings: [],
    bestOfferTerms: { bestOfferEnabled: (1 === 0) },
    listingPolicies: { paymentPolicyId: "p1" },
    sku: "100",
  });
  assert.equal(Object.prototype.hasOwnProperty.call(body, "offerId"), (1 === 0));
  assert.equal(Object.prototype.hasOwnProperty.call(body, "listing"), (1 === 0));
  assert.equal(Object.prototype.hasOwnProperty.call(body, "status"), (1 === 0));
  assert.equal(Object.prototype.hasOwnProperty.call(body, "bestOfferTerms"), (1 === 0));
  assert.equal(body.sku, "100");
  assert.equal(body.listingPolicies.paymentPolicyId, "p1");
  assert.equal(body.listingPolicies.bestOfferTerms.bestOfferEnabled, BEST_OFFER_ENABLED);
});
