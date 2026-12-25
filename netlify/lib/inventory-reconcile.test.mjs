import assert from "node:assert/strict";
import { activeListLooksComplete, liveEbayListingsToAdopt, reconcileAlertText, reconcileFindings, staleEbayListed } from "./inventory-reconcile.mjs";

const findings = reconcileFindings({
  units: [
    { sku: "11352", title: "bagsmart travel backpack", state: "available", qty_on_hand: 1, is_stocked: false /* pragma: allowlist secret */ },
    { sku: "11442", title: "Artic Zone Titan", state: "sold", qty_on_hand: 0, is_stocked: false /* pragma: allowlist secret */ },
    { sku: "99999", title: "Still for sale", state: "available", qty_on_hand: 1, is_stocked: false /* pragma: allowlist secret */ },
    { sku: "12488", title: "Bose Flex stocked", state: "available", qty_on_hand: 3, is_stocked: true /* pragma: allowlist secret */ },
  ],
  sales: [
    { sku: "11352", channel: "depop", price_cents: 2200, sold_at: "2026-10-21T18:00:00Z", voided_at: null },
    { sku: "12488", channel: "ebay", price_cents: 9900, sold_at: "2026-12-01T18:00:00Z", voided_at: null },
  ],
  orders: [],
  listings: [
    { sku: "11442", channel: "depop", status: "listed", listing_id: "945694376" },
    { sku: "99999", channel: "ebay", status: "listed", listing_id: "1" },
    { sku: "11442", channel: "ebay", status: "delisted", listing_id: "2" },
  ],
});

assert.equal(findings.soldButAvailable.length, 1);
assert.equal(findings.soldButAvailable[0].sku, "11352");
assert.equal(findings.soldStillListed.length, 1);
assert.equal(findings.soldStillListed[0].channel, "depop");
assert.match(reconcileAlertText(findings), /11352/);
assert.match(reconcileAlertText(findings), /11442/);

const quiet = reconcileFindings({
  units: [{ sku: "1", state: "available", title: "Ok", qty_on_hand: 1, is_stocked: false /* pragma: allowlist secret */ }],
  sales: [],
  orders: [{ sku: "UNMATCHED", channel: "depop", status: "paid" }],
  listings: [],
});
assert.equal(quiet.soldButAvailable.length, 0);

const stale = staleEbayListed({
  listings: [
    { sku: "12614", channel: "ebay", status: "listed", listing_id: "820439331115" },
    { sku: "12501", channel: "ebay", status: "listed", listing_id: "820410419155" },
    { sku: "11549", channel: "ebay", status: "listed", listing_id: "820298837636" },
  ],
  activeItemIds: ["820298837636"],
});
assert.deepEqual(stale.map((row) => row.sku), ["12501", "12614"]);
assert.deepEqual(staleEbayListed({
  listings: [{ sku: "12614", channel: "ebay", status: "listed", listing_id: "820439331115" }],
  activeItemIds: [],
}), []);
assert.equal(activeListLooksComplete(0, 700), false);
assert.equal(activeListLooksComplete(10, 700), false);
assert.equal(activeListLooksComplete(722, 3), true);

const adopt = liveEbayListingsToAdopt({
  active: [
    { sku: "89011", itemId: "820510938331", listingStatus: "Active", quantity: 1, quantitySold: 0 },
    { sku: "11539", itemId: "820510976485", listingStatus: "Active", quantity: 1, quantitySold: 0 },
    { sku: "11539", itemId: "820511020911", listingStatus: "Active", quantity: 1, quantitySold: 0 },
    { sku: "11326", itemId: "820510900001", listingStatus: "Active", quantity: 1, quantitySold: 0 },
    { sku: "89033", itemId: "820523412452", listingStatus: "Active", quantity: 86, quantitySold: 0 },
  ],
  units: [
    { sku: "89011", state: "available", qty_on_hand: 1 },
    { sku: "11539", state: "available", qty_on_hand: 1 },
    { sku: "11326", state: "sold", qty_on_hand: 0 },
    { sku: "89033", state: "available", qty_on_hand: 86 },
  ],
  listings: [
    { sku: "89011", channel: "ebay", status: "delisted", listing_id: "820503232955" },
    { sku: "89033", channel: "ebay", status: "listed", listing_id: "820523412452" },
  ],
});
assert.deepEqual(adopt, [
  { sku: "11539", listing_id: "820511020911" },
  { sku: "89011", listing_id: "820510938331" },
]);

console.log("inventory-reconcile.test.mjs ok");
