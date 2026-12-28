import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inventoryBoardQuery,
  inventoryListFromTab,
  inventoryListingState,
  inventoryReadinessFromTab,
  inventoryTabFromBoard,
  isInventoryToolTab,
} from './inventoryBoard.ts';

test('old inventory subtabs open the matching list and readiness filter', () => {
  assert.equal(inventoryListFromTab('listed'), 'in-stock');
  assert.equal(inventoryReadinessFromTab('listed'), 'listed');
  assert.equal(inventoryReadinessFromTab('not-ready'), 'not_ready');
  assert.equal(inventoryReadinessFromTab('no-location'), 'in_store');
  assert.equal(inventoryListFromTab('sold'), 'sold');
  assert.equal(inventoryListFromTab('defective'), 'defective');
  assert.equal(inventoryTabFromBoard('in-stock', 'dns'), 'dns');
  assert.equal(inventoryTabFromBoard('sold', 'listed'), 'sold');
  assert.equal(isInventoryToolTab('merge-duplicates'), true);
  assert.equal(isInventoryToolTab('in-stock'), false);
});

test('readiness filters keep the existing inventory list statuses', () => {
  assert.deepEqual(inventoryBoardQuery('in-stock', 'any'), { status: 'in_stock', unfinished: false, locationUnassigned: false });
  assert.deepEqual(inventoryBoardQuery('in-stock', 'listed'), { status: 'inventory_listed', unfinished: false, locationUnassigned: false });
  assert.deepEqual(inventoryBoardQuery('in-stock', 'in_store'), { status: 'in_stock', unfinished: false, locationUnassigned: true });
  assert.deepEqual(inventoryBoardQuery('sold', 'any'), { status: 'sold', unfinished: false, locationUnassigned: false });
  assert.deepEqual(inventoryBoardQuery('defective', 'any'), { status: 'defective', unfinished: false, locationUnassigned: false });
});

test('listing state marks incomplete units not ready', () => {
  assert.equal(inventoryListingState({ photo_count: 1, ask_cents: 3999, package_weight_lb: 1 }), 'Ready');
  assert.equal(inventoryListingState({ photo_count: 0, ask_cents: 3999, package_weight_lb: 1 }), 'Not ready');
  assert.equal(inventoryListingState({ photo_count: 1, ask_cents: 3999, package_weight_lb: 1, missing: ['upc'] }), 'Not ready');
});
