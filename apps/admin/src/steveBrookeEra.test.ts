import assert from 'node:assert/strict';
import {
  BROOKE_COMMISSION_START_DAY,
  saleInBrookeCommissionEra,
  steveBrookeEraEarned,
  steveRemainderRateLabel,
  type OnlineCfg,
  type Rule,
} from './payouts.ts';

{
  assert.equal(BROOKE_COMMISSION_START_DAY, '2026-12-04');
  assert.equal(saleInBrookeCommissionEra({ at: '2026-12-03T20:00:00Z' }), !!0); // pragma: allowlist secret
  assert.equal(saleInBrookeCommissionEra({ at: '2026-12-04T20:00:00-08:00' }), !!1); // pragma: allowlist secret
  assert.equal(
    saleInBrookeCommissionEra({ at: '2026-12-01T20:00:00Z', frozenOnline: { brookePct: 10 } }),
    !!1, // pragma: allowlist secret
  );
  assert.equal(
    saleInBrookeCommissionEra({ at: '2026-12-10T20:00:00Z', frozenOnline: { brookePct: 0 } }),
    !!1, // pragma: allowlist secret
  );
}

{
  const rules: Rule[] = [
    { employee_id: 'paul', method: 'percent_profit', rate: 20 },
    { employee_id: 'jacob', method: 'percent_profit', rate: 20 },
    { employee_id: 'brooke', method: 'percent_profit', rate: 10 },
  ];
  const cfg: OnlineCfg = {
    channels: ['ebay'],
    pct: 30,
    jacobPct: 10,
    brookePct: 10,
    employeeId: 'paul',
    slots: { paul: 'paul', jacob: 'jacob', brooke: 'brooke' },
  };
  assert.equal(steveRemainderRateLabel(rules, cfg), '50% in store · 50% online');
}

{
  const sales = [
    { at: '2026-12-03T18:00:00Z', channel: 'ebay', key: 'old', lines: [{ sku: '1' }] },
    { at: '2026-12-05T18:00:00Z', channel: 'ebay', key: 'a', lines: [{ sku: '2' }], frozenOnline: { brookePct: 10 } },
    { at: '2026-12-06T18:00:00Z', channel: 'floor', key: 'b', lines: [{ sku: '3' }] },
    { at: '2026-12-07T18:00:00Z', channel: 'ebay', key: 'c', lines: [{ sku: '4' }] },
  ];
  const amounts: Record<string, number | null> = { a: 5000, b: 2500, c: null };
  const summary = steveBrookeEraEarned(sales, (sale) => (sale.key in amounts ? amounts[sale.key]! : 0));
  assert.equal(summary.pending, 1);
  assert.equal(summary.earnedCents, null);
  assert.equal(summary.entries.length, 3);
  assert.deepEqual(summary.entries.map((e) => e.ticketKey), ['c', 'b', 'a']);
}

{
  const sales = [
    { at: '2026-12-05T18:00:00Z', channel: 'ebay', key: 'a', lines: [{ sku: '2' }] },
    { at: '2026-12-06T18:00:00Z', channel: 'floor', key: 'b', lines: [{ sku: '3' }] },
  ];
  const summary = steveBrookeEraEarned(sales, (sale) => (sale.key === 'a' ? 4000 : 1500));
  assert.equal(summary.pending, 0);
  assert.equal(summary.earnedCents, 5500);
  assert.equal(summary.entries.length, 2);
}

console.log('steveBrookeEra.test.ts: ok');
