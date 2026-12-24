import assert from 'node:assert/strict';
import {
  channelMayNeedShipLabel,
  cheapestShipEstimateCents,
  isEstimatedShipSource,
  isRealLabelShipSource,
  pirateShipLabelCents,
  splitLiveSalesShipping,
} from './cheapestShipEstimate.ts';

{
  // Zone-6 cheapest label table (not zone-8 Shippo fallback).
  assert.equal(
    cheapestShipEstimateCents({ weight_lb: 4, length_in: 4, width_in: 4, height_in: 4 }),
    880,
  );
  assert.equal(
    cheapestShipEstimateCents({ weight_lb: 0.5, length_in: 10, width_in: 8, height_in: 4 }),
    650,
  );
  // Weight alone is enough.
  assert.equal(cheapestShipEstimateCents({ weight_lb: 2 }), 880);
  // Big box uses dimensional weight → 15–30 lb bracket.
  assert.equal(
    cheapestShipEstimateCents({ weight_lb: 2, length_in: 24, width_in: 12, height_in: 10 }),
    2400,
  );
  assert.equal(cheapestShipEstimateCents({ weight_lb: 0 }), null);
  assert.equal(cheapestShipEstimateCents(null), null);
  assert.equal(pirateShipLabelCents(650), 631);
  assert.equal(pirateShipLabelCents(880), 854);
}

{
  assert.equal(isRealLabelShipSource('ebay'), !!1); // pragma: allowlist secret
  assert.equal(isRealLabelShipSource('ebay|pending:110'), !!1); // pragma: allowlist secret
  assert.equal(isRealLabelShipSource('estimated'), !!0); // pragma: allowlist secret
  assert.equal(isEstimatedShipSource('baked'), !!1); // pragma: allowlist secret
  assert.equal(isEstimatedShipSource('none'), !!0); // pragma: allowlist secret
  assert.equal(channelMayNeedShipLabel('ebay'), !!1); // pragma: allowlist secret
  assert.equal(channelMayNeedShipLabel('floor'), !!0); // pragma: allowlist secret
  assert.equal(channelMayNeedShipLabel('website'), !!0); // pragma: allowlist secret
  assert.equal(channelMayNeedShipLabel('depop'), !!0); // pragma: allowlist secret
}

{
  const pkgs = {
    '1001': { weight_lb: 1, length_in: 10, width_in: 8, height_in: 4 },
  };
  const split = splitLiveSalesShipping(
    [
      {
        ticket_key: 'bought',
        channel: 'ebay',
        sku: '1001',
        ship_cost_cents: 900,
        ship_cost_source: 'ebay',
      },
      {
        ticket_key: 'baked',
        channel: 'ebay',
        sku: '1001',
        ship_cost_cents: 1500,
        ship_cost_source: 'estimated',
      },
      {
        ticket_key: 'pending',
        channel: 'ebay',
        sku: '1001',
        ship_cost_cents: 0,
        ship_cost_source: 'none',
      },
      {
        ticket_key: 'store',
        channel: 'floor',
        sku: '1001',
        ship_cost_cents: 0,
        ship_cost_source: 'none',
      },
    ],
    pkgs,
  );

  assert.equal(split.actualLabelCents, 900);
  // Baked ledger replaced with Pirate Ship under the zone-6 $6.50 label; pending too.
  assert.equal(split.estShippingCents, 631 + 631);
  assert.equal(split.estOrderCount, 2);
  assert.equal(split.freeShipLabelCents, 900 + 631 + 631);
  assert.equal(split.buyerShipLabelCents, 0);
  assert.equal(split.pendingLabelCreditCents, 0);
}

{
  // Multi-line ticket: one estimate, combined weight.
  const split = splitLiveSalesShipping(
    [
      { ticket_key: 'bundle', channel: 'ebay', sku: 'a', ship_cost_source: 'none' },
      { ticket_key: 'bundle', channel: 'ebay', sku: 'b', ship_cost_source: 'none' },
    ],
    {
      a: { weight_lb: 1, length_in: 8, width_in: 6, height_in: 4 },
      b: { weight_lb: 1, length_in: 8, width_in: 6, height_in: 4 },
    },
  );
  assert.equal(split.estOrderCount, 1);
  assert.equal(split.estShippingCents, 854); // 2 lb combined → ≤5 lb bracket, Pirate Ship
}

{
  // Buyer-paid shipping stays out of the free-ship label estimate.
  const split = splitLiveSalesShipping(
    [
      { ticket_key: 'free', channel: 'ebay', sku: '1001', ship_cost_source: 'none', shipping_cents: 0 },
      { ticket_key: 'buyer', channel: 'ebay', sku: '1001', ship_cost_source: 'none', shipping_cents: 799 },
    ],
    { '1001': { weight_lb: 1, length_in: 10, width_in: 8, height_in: 4 } },
  );
  assert.equal(split.estOrderCount, 1);
  assert.equal(split.estShippingCents, 631);
  assert.equal(split.freeShipLabelCents, 631);
  assert.equal(split.buyerShipLabelCents, 631);
}

{
  // Depop provides the label. A weight guess, a baked quote, and a recorded cost stay out.
  const split = splitLiveSalesShipping(
    [
      { ticket_key: 'soap', channel: 'depop', sku: '11524', ship_cost_source: 'none', shipping_cents: 0 },
      { ticket_key: 'rug', channel: 'Depop', sku: '11861', ship_cost_cents: 1358, ship_cost_source: 'estimated', shipping_cents: 0 },
      { ticket_key: 'typed', channel: 'depop', sku: '11524', ship_cost_cents: 900, ship_cost_source: 'manual', shipping_cents: 0 },
      { ticket_key: 'ebay', channel: 'ebay', sku: '1001', ship_cost_source: 'none', shipping_cents: 0 },
    ],
    {
      '11524': { weight_lb: 4.06, length_in: 12, width_in: 10, height_in: 6 },
      '11861': { weight_lb: 6, length_in: 60, width_in: 5, height_in: 5 },
      '1001': { weight_lb: 1, length_in: 10, width_in: 8, height_in: 4 },
    },
  );
  assert.equal(split.estOrderCount, 1);
  assert.equal(split.estShippingCents, 631);
  assert.equal(split.actualLabelCents, 0);
  assert.equal(split.freeShipLabelCents, 631);
}

console.log('cheapestShipEstimate.test.ts: ok');
