import assert from 'node:assert/strict';
import {
  channelMayNeedShipLabel,
  cheapestShipEstimateCents,
  DEFAULT_SHIP_TIERS,
  isEstimatedShipSource,
  isRealLabelShipSource,
  splitLiveSalesShipping,
} from './cheapestShipEstimate.ts';

{
  assert.equal(
    cheapestShipEstimateCents({ weight_lb: 4, length_in: 4, width_in: 4, height_in: 4 }),
    2745,
  );
  assert.equal(
    cheapestShipEstimateCents({ weight_lb: 0.5, length_in: 10, width_in: 8, height_in: 4 }),
    1365,
  );
  assert.equal(
    cheapestShipEstimateCents({ weight_lb: 2, length_in: 24, width_in: 12, height_in: 10 }),
    12480,
  );
  assert.equal(
    cheapestShipEstimateCents({ weight_lb: 71, length_in: 4, width_in: 4, height_in: 4 }),
    null,
  );
  assert.equal(cheapestShipEstimateCents({ weight_lb: 2 }), null);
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
    { manual_shipping_tiers: DEFAULT_SHIP_TIERS },
  );

  assert.equal(split.actualLabelCents, 900);
  assert.equal(split.estShippingCents, 1500 + 1365);
  assert.equal(split.estOrderCount, 2);
  assert.equal(split.pendingLabelCreditCents, 0);
}

console.log('cheapestShipEstimate.test.ts: ok');
