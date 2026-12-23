import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventorySoldLabel, inventoryUnitSold } from './inventorySoldMark.ts';
import { inventoryFilterRpcArgs, inventoryFiltersActive, inventoryListRpcExtras, DEFAULT_INVENTORY_FILTERS } from './inventoryFilters.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('sold and depleted units are marked SOLD', () => {
  assert.equal(inventoryUnitSold({ state: 'sold', qty_on_hand: 1 }), true);
  assert.equal(inventorySoldLabel({ state: 'available', qty_on_hand: 0, is_stocked: true }), 'SOLD');
  assert.equal(inventoryUnitSold({ state: 'available', qty_on_hand: 1 }), false);
  assert.equal(inventoryUnitSold({ state: 'reserved', qty_on_hand: 2 }), false);
});

test('inventory filter args stay on the default list until a filter is chosen', () => {
  assert.equal(inventoryFiltersActive(DEFAULT_INVENTORY_FILTERS), false);
  assert.deepEqual(inventoryListRpcExtras(DEFAULT_INVENTORY_FILTERS), {});
  assert.deepEqual(inventoryFilterRpcArgs({ received: '30d', price: 'under25', sort: 'price_desc' }), {
    p_sort: 'price_desc',
    p_received: '30d',
    p_price: 'under25',
  });
});

test('in stock stays in stock, and sold previews use the red SOLD mark', () => {
  const app = readFileSync(join(here, 'appMode/AppInventory.tsx'), 'utf8');
  const detail = readFileSync(join(here, 'appMode/AppItemDetail.tsx'), 'utf8');
  const desktop = readFileSync(join(here, 'InventoryPage.tsx'), 'utf8');
  assert.match(app, /inventoryListStatus\(tabStatus, query\)/);
  assert.match(app, /inventorySoldLabel/);
  assert.match(app, /inv-sold-mark/);
  assert.match(app, /Filter\{inventoryFiltersActive/);
  assert.match(detail, /inv-sold-mark/);
  assert.match(detail, /SOLD/);
  assert.match(desktop, /inventorySoldLabel/);
  assert.match(desktop, /Filter/);
});
