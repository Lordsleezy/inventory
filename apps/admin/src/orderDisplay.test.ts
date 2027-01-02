import test from 'node:test';
import assert from 'node:assert/strict';
import { displayOrderTitle, orderLineQty, orderLineQtyCallout, orderLineQtyLabel, orderPackPick, orderPackSkuLine, orderSkuLine, orderSoldConditionLabel, shipmentSoldConditionLabel, STORE_PHONE_SEG } from './orderDisplay.ts';

test('displayOrderTitle strips trailing pipe SKU suffix', () => {
  assert.equal(displayOrderTitle('Pura 5 Diffuser | SKU 99876'), 'Pura 5 Diffuser');
  assert.equal(displayOrderTitle('Widget | SKU99876'), 'Widget');
  assert.equal(displayOrderTitle('Widget | sku 12'), 'Widget');
});

test('displayOrderTitle leaves titles without suffix unchanged', () => {
  assert.equal(displayOrderTitle('ACHIM Buffalo Check Window Curtain Panel'), 'ACHIM Buffalo Check Window Curtain Panel');
  assert.equal(displayOrderTitle(''), 'Item');
});

test('pack orders tell the warehouse to pull singles of the parent SKU', () => {
  const pack = { sku: '90023', line_qty: 1, pack_parent_sku: '89032', pack_of: 3 };
  assert.deepEqual(orderPackPick(pack), { parentSku: '89032', packSku: '90023', packOf: 3, pull: 3 });
  assert.equal(orderSkuLine(pack), 'Pull 3 of SKU 89032');
  assert.equal(orderPackSkuLine(pack), 'Pack SKU 90023');
  assert.equal(orderSkuLine({ sku: '90023', line_qty: 2, pack_parent_sku: '89032', pack_of: 3 }), 'Pull 6 of SKU 89032');
  assert.equal(orderSkuLine({ sku: '89032', line_qty: 1 }), 'SKU 89032');
  assert.equal(orderPackSkuLine({ sku: '89032' }), '');
});

test('orderLineQty shows only multi-qty', () => {
  assert.equal(orderLineQty(2), 2);
  assert.equal(orderLineQty(1), null);
  assert.equal(orderLineQty(null), null);
  assert.equal(orderLineQty(undefined), null);
});

test('orderLineQtyLabel shows only multi-qty', () => {
  assert.equal(orderLineQtyLabel(2), '×2');
  assert.equal(orderLineQtyLabel(1), '');
  assert.equal(orderLineQtyLabel(null), '');
  assert.equal(orderLineQtyLabel(undefined), '');
});

test('orderLineQtyCallout spells out packing qty', () => {
  assert.equal(orderLineQtyCallout(2), 'Ship 2');
  assert.equal(orderLineQtyCallout(3, 'Pack'), 'Pack 3');
  assert.equal(orderLineQtyCallout(1), '');
});

test('store phone clerk queues use Weigh Pack Ship', () => {
  assert.equal(STORE_PHONE_SEG.verifyWeight, 'Weigh');
  assert.equal(STORE_PHONE_SEG.toShip, 'Pack');
  assert.equal(STORE_PHONE_SEG.packaged, 'Ship');
});

test('phone order queues show the sold grade instead of a blank channel stand-in', () => {
  assert.equal(orderSoldConditionLabel('Used - Good'), 'Used - Good');
  assert.equal(orderSoldConditionLabel('  Open box  '), 'Open box');
  assert.equal(orderSoldConditionLabel(''), 'No grade');
  assert.equal(orderSoldConditionLabel(null), 'No grade');
  assert.equal(shipmentSoldConditionLabel([{ condition: 'New' }, { condition: 'New' }, { condition: 'Used - Fair' }]), 'New · Used - Fair');
});
