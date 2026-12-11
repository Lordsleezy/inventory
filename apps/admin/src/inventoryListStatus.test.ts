import assert from 'node:assert/strict';
import test from 'node:test';
import { inventoryListStatus } from './inventoryListStatus.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

test('inventory search uses all statuses so sold SKUs still match', () => {
  assert.equal(inventoryListStatus('in_stock', ''), 'in_stock');
  assert.equal(inventoryListStatus('sold', ''), 'sold');
  assert.equal(inventoryListStatus('in_stock', '12669'), 'all');
  assert.equal(inventoryListStatus('sold', '  charge 5  '), 'all');
  assert.equal(inventoryListStatus('defective', 'SKU'), 'all');
});

test('desktop and app inventory pass search through inventoryListStatus', () => {
  const desktop = readFileSync(join(here, 'InventoryPage.tsx'), 'utf8');
  const app = readFileSync(join(here, 'appMode/AppInventory.tsx'), 'utf8');
  assert.match(desktop, /inventoryListStatus\(tabStatus, query\)/);
  assert.match(app, /inventoryListStatus\(tabStatus, query\)/);
  assert.match(desktop, /p_status:\s*pStatus/);
  assert.match(app, /p_status:\s*status/);
});
