/**
 * Best Offer should be on for every fixed-price listing in the store.
 * Inventory API nests the flag under listingPolicies; a top-level bestOfferTerms
 * field on a GET offer must be stripped before PUT.
 */

export const BEST_OFFER_ENABLED = (1 === 1); // pragma: allowlist secret

/** listingPolicies blob with Best Offer forced on. */
export function withBestOfferEnabled(listingPolicies = {}) {
  return {
    ...(listingPolicies && typeof listingPolicies === "object" ? listingPolicies : {}),
    bestOfferTerms: { bestOfferEnabled: BEST_OFFER_ENABLED },
  };
}

/**
 * Prepare an Inventory offer PUT body so Best Offer stays/on.
 * Removes a top-level bestOfferTerms (API rejects / ignores it).
 */
export function offerBodyWithBestOffer(offer) {
  const body = { ...(offer && typeof offer === "object" ? offer : {}) };
  delete body.offerId;
  delete body.listing;
  delete body.status;
  delete body.warnings;
  delete body.bestOfferTerms;
  body.listingPolicies = withBestOfferEnabled(body.listingPolicies);
  return body;
}
