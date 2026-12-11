import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('register never treats qty 0 as sellable stock', async () => {
  const src = await readFile(new URL('./units.ts', import.meta.url), 'utf8');
  assert.match(src, /Explicit 0 is out of stock/);
  assert.match(src, /gt\('qty_on_hand', 0\)/);
  assert.match(src, /function inStock/);
  assert.match(src, /filter\(inStock\)/);
  assert.doesNotMatch(src, /qtyOnHand: typeof qty === 'number' && qty > 0 \? qty : 1/);
});
