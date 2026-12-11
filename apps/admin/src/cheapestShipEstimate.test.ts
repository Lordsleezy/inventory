import assert from 'node:assert/strict';
import {
  channelMayNeedShipLabel,
  cheapestShipEstimateCents,
  isEstimatedShipSource,
  isRealLabelShipSource,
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
  // Baked ledger $15 replaced with zone-6 $6.50; pending also $6.50.
  assert.equal(split.estShippingCents, 650 + 650);
  assert.equal(split.estOrderCount, 2);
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
  assert.equal(split.estShippingCents, 880); // 2 lb combined → ≤5 lb bracket
}

console.log('cheapestShipEstimate.test.ts: ok');
