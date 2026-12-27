import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defectiveSkuLabel, readyToListCount, totalsBalance, inventoryBucketStatus } from './totalsMath.ts';

test('listed eBay SKUs can differ from listed pieces while physical stock still balances', () => {
  assert.equal(totalsBalance({
    total: 1687,
    total_skus: 1344,
    listed: 796,
    listed_pieces: 1128,
    not_listed: 5,
    not_ready: 3,
    dns: 61,
    defective: 489,
    never_list: 1,
  }), true);
  assert.equal(totalsBalance({
    total: 712,
    total_skus: 650,
    listed: 604,
    listed_pieces: 604,
    not_listed: 41,
    defective: 67,
  }), true);
  assert.equal(totalsBalance({
    total: 712,
    total_skus: 650,
    listed: 604,
    listed_pieces: 603,
    not_listed: 41,
    defective: 67,
  }), false);
});

test('ready and not-ready cards stay separate and point to their matching server filters', () => {
  assert.equal(totalsBalance({ total: 21, listed: 1, listed_pieces: 3, not_listed: 3, not_ready: 4, dns: 5, defective: 6 }), true);
  assert.equal(totalsBalance({ total: 21, listed: 1, listed_pieces: 3, not_listed: 7, not_ready: 4, dns: 5, defective: 6 }), false);
  assert.equal(inventoryBucketStatus('total'), 'inventory_total');
  assert.equal(inventoryBucketStatus('listed'), 'inventory_listed');
  assert.equal(inventoryBucketStatus('not_listed'), 'inventory_not_listed');
  assert.equal(inventoryBucketStatus('not_ready'), 'inventory_not_ready');
  assert.equal(inventoryBucketStatus('dns'), 'dns');
  assert.equal(inventoryBucketStatus('defective'), 'defective');
});

test('ready to list counts each ready SKU', () => {
  assert.equal(readyToListCount({
    total: 5351, listed: 706, listed_pieces: 3808, not_listed: 438, not_listed_skus: 99, not_listed_groups: 98, defective: 540,
  }), 99);
  assert.equal(readyToListCount({
    total: 21, listed: 1, listed_pieces: 3, not_listed: 3, not_listed_skus: 2, defective: 6,
  }), 2);
});

test('defective SKU label sits beside the SKU count', () => {
  assert.equal(defectiveSkuLabel(12), '12 are defective');
  assert.equal(defectiveSkuLabel(1), '1 is defective');
  assert.equal(defectiveSkuLabel(0), '0 are defective');
});

test('DNS is a separate physical stock bucket', () => {
  assert.equal(totalsBalance({ total: 738, listed: 474, listed_pieces: 474, not_listed: 164, defective: 62, dns: 38 }), true);
  assert.equal(totalsBalance({ total: 738, listed: 474, listed_pieces: 474, not_listed: 202, defective: 62, dns: 38 }), false);
});
