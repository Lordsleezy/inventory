import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProfitSplitRows } from './profitSplitMath.ts';
import type { OnlineCfg, Rule, TicketLike } from './payouts.ts';

const paul = 'paul-id';
const jacob = 'jacob-id';
const brooke = 'brooke-id';

const cfg: OnlineCfg = {
  channels: ['ebay'],
  pct: 30,
  jacobPct: 10,
  brookePct: 10,
  employeeId: paul,
  slots: { paul, jacob, brooke },
  absorbFees: !!0, // pragma: allowlist secret
};

const rules: Rule[] = [
  { employee_id: paul, method: 'percent_profit', rate: 10 },
  { employee_id: jacob, method: 'percent_profit', rate: 20 },
];

function sale(partial: Partial<TicketLike> & { key: string; at: string }): TicketLike & { key: string; at: string } {
  return {
    subtotal: 10000,
    cost: 2000,
    channel: 'ebay',
    feeCents: 1000,
    shipCostCents: 0,
    shipCostSource: 'none',
    processingFeeCents: 0,
    shippingCents: 0,
    lines: [{ sku: '1', price_cents: 10000, cost_cents: 2000, shipping_cents: 0, channel_fee_cents: 1000, ship_cost_cents: 0, processing_fee_cents: 0 }],
    ...partial,
  };
}

test('all-time profit split includes Brooke online share', () => {
  // profit base = 10000 - 1000 - 2000 = 7000 → Paul 2100, Jacob 700, Brooke 700
  const { rows } = buildProfitSplitRows({
    start: '2020-01-01',
    end: '2027-01-01',
    profitCents: 50000,
    sales: [sale({ key: 'sale:1', at: '2026-12-01T12:00:00Z' })],
    rules,
    cfg,
    frozen: null,
    expenses: [],
    personName: (id) => ({ [paul]: 'Paul', [jacob]: 'Jacob', [brooke]: 'Brooke' }[id] || id),
  });
  assert.deepEqual(
    rows.map((r) => ({ name: r.name, cents: r.cents, note: r.note })),
    [
      { name: 'Jacob', cents: 700, note: '20% in store · 10% online' },
      { name: 'Paul', cents: 2100, note: '10% in store · 30% online' },
      { name: 'Brooke', cents: 700, note: '0% in store · 10% online' },
      { name: 'Steve', cents: 46500, note: 'After commissions. Marketplace fees already reduce commission profit on new sales.' },
    ],
  );
});

test('Brooke still appears when she has no in-store payout rule', () => {
  const { rows } = buildProfitSplitRows({
    start: '2020-01-01',
    end: '2027-01-01',
    profitCents: 10000,
    sales: [],
    rules: [{ employee_id: paul, method: 'percent_profit', rate: 10 }],
    cfg,
    frozen: null,
    expenses: [],
    personName: (id) => ({ [brooke]: 'Brooke' }[id] || 'x'),
  });
  assert.equal(rows.find((r) => r.name === 'Brooke')?.note, '0% in store · 10% online');
  assert.ok(rows.some((r) => r.name === 'Brooke'));
});
