import test from 'node:test';
import assert from 'node:assert/strict';
import { enrichInventoryReturns } from './books/enrichInventoryReturns.ts';
import { profitStatement } from './books/profitSheet.ts';
import type { BooksWorkbook, InventorySummary, Report } from './books/types.ts';

test('enrichInventoryReturns copies refunded_at from report returns so open returns clear', () => {
  const inventory = {
    returns: [
      { sku: 'A1', order_id: 'ord-1', status: 'requested', refund_cents: 5000 },
      { sku: 'B2', order_id: 'ord-2', status: 'requested', refund_cents: 1200 },
    ],
  } as unknown as InventorySummary;
  const report = {
    returns: [
      { sku: 'A1', external_order_id: 'ord-1', status: 'requested', refund_cents: 5000, refunded_at: '2026-11-28T18:00:00Z' },
      { sku: 'B2', external_order_id: 'ord-2', status: 'requested', refund_cents: 1200 },
    ],
  } as unknown as Report;
  const enriched = enrichInventoryReturns(inventory, report);
  assert.equal(enriched.returns?.[0]?.refunded_at, '2026-11-28T18:00:00Z');
  assert.equal(enriched.returns?.[1]?.refunded_at ?? null, null);

  const lines = profitStatement({
    sales: { rows: [], channelTotals: [], totals: { commission: 0, profit: 0 } },
    inventory: enriched,
  } as unknown as BooksWorkbook);
  const open = lines.find((line) => line.label === 'Open returns');
  assert.equal(open?.cents, 1200);
});
