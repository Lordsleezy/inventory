import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('Orders pages do not show eBay listing revise errors after a weight save', async () => {
  const files = [
    'appMode/AppOrders.tsx',
    'OrdersPage.tsx',
    'appMode/AppOrderRow.tsx',
    'appMode/AppShipmentCard.tsx',
    'appMode/AppOrderDetail.tsx',
  ];
  const sources = await Promise.all(files.map(async (file) => [file, await readFile(path.join(root, file), 'utf8')] as const));
  for (const [file, source] of sources) {
    assert.doesNotMatch(source, /eBay weight sync failed/, `${file} still shows the eBay weight sync error`);
    assert.doesNotMatch(source, /ebay_weight_sync_error \|\|/, `${file} still prints the raw eBay weight sync error`);
    assert.doesNotMatch(source, /setError\(syncErr/, `${file} still puts the eBay sync failure on the Orders page`);
  }
  const orders = sources.find(([file]) => file === 'appMode/AppOrders.tsx')?.[1] || '';
  const row = sources.find(([file]) => file === 'appMode/AppOrderRow.tsx')?.[1] || '';
  assert.match(orders, /sync_ebay_weight/);
  assert.match(row, /Weight sent to eBay/);
});
