import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EBAY_PAYOUT_LABEL_GATE_AT,
  ebayNeedsShippingLabel,
  parseShipCostSource,
} from './shipCostSource.ts';
import { payout, payoutHoldForTicket, payoutHoldLabel, pendingPayoutFilterLabel, pendingPayoutLinkLabel, type Rule } from './payouts.ts';

test('ebayNeedsShippingLabel never holds non-eBay channels', () => {
  assert.equal(ebayNeedsShippingLabel('floor', 'none', 0, '2026-12-06T00:00:00Z'), false); // pragma: allowlist secret
  assert.equal(ebayNeedsShippingLabel('depop', null, null, '2026-12-06T00:00:00Z'), false); // pragma: allowlist secret
});

test('ebayNeedsShippingLabel grandfathers Nest / past orders before the gate', () => {
  assert.equal(ebayNeedsShippingLabel('ebay', 'none', 0, '2026-11-27T06:35:15Z'), false); // pragma: allowlist secret
  assert.equal(ebayNeedsShippingLabel('ebay', 'estimated', 690, '2026-12-04T12:00:00Z'), false); // pragma: allowlist secret
});

test('ebayNeedsShippingLabel holds post-gate eBay until a real label lands', () => {
  const after = '2026-12-06T12:00:00Z';
  assert.equal(ebayNeedsShippingLabel('ebay', 'none', 0, after), true); // pragma: allowlist secret
  assert.equal(ebayNeedsShippingLabel('ebay', 'estimated', 800, after), true); // pragma: allowlist secret
  assert.equal(ebayNeedsShippingLabel('ebay', 'ebay', 690, after), false); // pragma: allowlist secret
  assert.equal(ebayNeedsShippingLabel('ebay', 'shippo', 690, after), false); // pragma: allowlist secret
  assert.equal(ebayNeedsShippingLabel('ebay', 'manual', 690, after), false); // pragma: allowlist secret
  assert.equal(ebayNeedsShippingLabel('ebay', 'ebay|pending:11021', 690, after), false); // pragma: allowlist secret
});

test('parseShipCostSource strips pending credit markers', () => {
  assert.deepEqual(parseShipCostSource('ebay|pending:11021'), {
    base: 'ebay',
    pendingCreditCents: 11021,
  });
});

test('payoutHoldLabel and payoutHoldForTicket', () => {
  assert.equal(payoutHoldLabel('label'), 'Needs label');
  assert.equal(payoutHoldLabel('cost'), 'Needs cost');
  assert.equal(payoutHoldForTicket({ subtotal: 100, cost: null, channel: 'ebay' }, true), 'cost'); // pragma: allowlist secret
  assert.equal(payoutHoldForTicket({ subtotal: 100, cost: 10, channel: 'ebay' }, true), 'label'); // pragma: allowlist secret
  assert.equal(payoutHoldForTicket({ subtotal: 100, cost: 10, channel: 'ebay' }, false), null); // pragma: allowlist secret
});


test('pending payout phone labels distinguish cost vs label holds', () => {
  assert.equal(pendingPayoutFilterLabel([]), 'Needs cost 0');
  assert.equal(pendingPayoutFilterLabel(['cost', 'cost']), 'Needs cost 2');
  assert.equal(pendingPayoutFilterLabel(['label', 'label', 'label']), 'Needs label 3');
  assert.equal(pendingPayoutFilterLabel(['label', 'cost', 'label']), 'Pending 3');
  assert.equal(pendingPayoutLinkLabel([]), null);
  assert.equal(pendingPayoutLinkLabel(['cost']), '1 need cost');
  assert.equal(pendingPayoutLinkLabel(['label', 'label']), '2 need label');
  assert.equal(pendingPayoutLinkLabel(['cost', 'label']), '2 pending');
});

test('browser payout math holds post-gate unlabeled eBay and still pays Nest-era sales', () => {
  const rule: Rule = { employee_id: 'paul', method: 'percent_profit', rate: 30 };
  const cfg = {
    channels: ['ebay'],
    pct: 30,
    employeeId: 'paul',
    absorbFees: !1,
  };
  const base = {
    subtotal: 10000,
    cost: 2000,
    channel: 'ebay',
    feeCents: 1000,
    shipCostCents: 0,
    shipCostSource: 'none',
    processingFeeCents: 0,
    shippingCents: 0,
  };
  assert.equal(
    payout({ ...base, at: '2026-11-27T06:35:15Z' }, rule, cfg),
    Math.round((10000 - 1000 - 2000) * 0.3),
  );
  assert.equal(
    payout({ ...base, at: '2026-12-06T12:00:00Z' }, rule, cfg),
    null,
  );
  assert.equal(
    payout({ ...base, at: '2026-12-06T12:00:00Z', shipCostCents: 690, shipCostSource: 'ebay' }, rule, cfg),
    Math.round((10000 - 1000 - 690 - 2000) * 0.3),
  );
  assert.ok(Date.parse(EBAY_PAYOUT_LABEL_GATE_AT) > 0);
});
