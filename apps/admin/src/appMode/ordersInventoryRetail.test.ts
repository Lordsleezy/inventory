import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('store phone Orders and Inventory use the retail weigh pack ship screens', async () => {
  const orders = await readFile(path.join(root, 'AppOrders.tsx'), 'utf8');
  const row = await readFile(path.join(root, 'AppOrderRow.tsx'), 'utf8');
  const detail = await readFile(path.join(root, 'AppOrderDetail.tsx'), 'utf8');
  const inventory = await readFile(path.join(root, 'AppInventory.tsx'), 'utf8');
  const sheet = await readFile(path.join(root, 'AppOrderShipVerifySheet.tsx'), 'utf8');
  const shell = await readFile(path.join(root, 'AppModeShell.tsx'), 'utf8');
  const css = await readFile(path.join(root, '..', 'floor-retail.css'), 'utf8');

  assert.match(shell, /const storePhone = true/);
  assert.match(shell, /storePhone=\{storePhone\}/);
  assert.match(orders, /orders-retail-head/);
  assert.match(orders, /storePhone \? ` orders-retail-rail\$\{isAdmin \? ' is-admin' : ''\}` : ''/);
  assert.match(orders, /STORE_PHONE_SEG/);
  assert.match(orders, /No packed orders waiting/);
  assert.match(row, /storePhone \? 'Weigh' : 'Add weight'/);
  assert.match(row, /storePhone \? 'Pack' : 'Packaged'/);
  assert.match(orders, /orderSoldConditionLabel/);
  assert.match(orders, /shipmentSoldConditionLabel/);
  assert.match(detail, /Weigh item/);
  assert.doesNotMatch(detail, /on file|Confirm on file|Use \$\{/);
  assert.match(detail, /Mark packed/);
  assert.match(detail, /orderSoldConditionLabel/);
  assert.match(detail, /captureOnly/);
  assert.match(inventory, /In stock on the floor/);
  assert.match(sheet, /orders-retail-viewfinder/);
  assert.match(css, /orders-retail-rail/);
  assert.match(css, /orders-retail-viewfinder/);
  assert.match(css, /app-order-detail-stack\.app-order-detail-v2[\s\S]*padding-bottom:\s*0\s*!important/);
  assert.match(css, /app-order-detail-v2 \.app-order-dock-v2[\s\S]*padding:\s*10px 16px 12px/);
  assert.match(css, /orders-retail \.orders-sticky-head[\s\S]*background-color:\s*var\(--retail-bg\)\s*!important/);
  assert.match(css, /orders-retail > \.app-group[\s\S]*overflow:\s*auto/);
  assert.match(css, /\[data-tab="orders"\]:has\(\.orders-retail\)\s*\{[^}]*padding-bottom:\s*0\s*!important/);
  assert.match(css, /\.app-pull-sheet:has\(\.orders-retail\)\s*\{[^}]*padding-bottom:\s*0\s*!important/);
  assert.match(css, /orders-retail > \.app-group\s*\{[^}]*padding-bottom:\s*calc\(76px/);
  assert.match(css, /app-order-photo-sheet \.app-order-photo-grid-thumb[\s\S]*max-height:\s*calc\(100dvh/);
  assert.match(css, /app-order-photo-sheet[\s\S]*z-index:\s*120/);
});
