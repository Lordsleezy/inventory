import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { bulkShipIds, bulkShipSelected, markRowsShipped, toggleBulkShip } from './bulkShip.ts';

const rows = [{ id: 'a', items: [{ id: 'a', sku: '1' }] }, { id: 'b', items: [{ id: 'b', sku: '2' }, { id: 'c', sku: '3' }] }, { id: 'd', items: [{ id: 'd', refund_requested_at: 'x' }] }];

test('bulk ship selection covers whole bundles and skips refunds', () => {
  assert.deepEqual(bulkShipIds(rows), ['a', 'b', 'c']);
  const ids = toggleBulkShip(['gone'], rows[1]);
  assert.deepEqual(bulkShipSelected(rows, ids).map((r) => r.id), ['b']);
  assert.deepEqual(toggleBulkShip(ids, rows[1]), ['gone']);
});

test('bulk ship keeps failed orders selected', async () => {
  const calls: string[] = [];
  const client = { rpc: async (_: string, a: { p_order: string }) => { calls.push(a.p_order); return { error: a.p_order === 'c' ? { message: 'order_not_packaged' } : null }; } } as unknown as SupabaseClient;
  const res = await markRowsShipped(client, rows.slice(0, 2));
  assert.deepEqual(calls, ['a', 'b', 'c']);
  assert.equal(res.note, 'Marked 1 order shipped');
  assert.deepEqual(res.failedIds, ['c']);
  assert.match(res.error, /SKU 3: it is not packaged/);
});

test('admins and clock login 2222 get bulk ship on desktop and mobile', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(read('./OrdersPage.tsx'), /shipSelect = \(!packOnly \|\| ordersOnly\) && view === 'packaged'/);
  assert.match(read('./appMode/AppOrders.tsx'), /shipSelect = \(isAdmin \|\| ordersOnly\) && seg === 'packaged'/);
});
